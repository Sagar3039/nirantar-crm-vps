/**
 * Snapshots & Templates Client API.
 * The `snapshots` callable on the VPS (server/src/admin/extras.js, vendored snapshots.js): capture, list, share,
 * import, deploy of prebuilt and custom snapshots.
 */
import { vpsCallable } from "@/lib/vpsCallable";

import { lt } from "./libText.js";
const callable = (name) => vpsCallable(name);

async function invoke(name, payload) {
  try {
    const res = await callable(name)(payload);
    return res.data;
  } catch (err) {
    const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "") || "Something went wrong. Please try again.");
    e.code = err?.code;
    throw e;
  }
}

/** Choices offered when capturing a snapshot (server key -> label). */
export const SNAPSHOT_COMPONENT_GROUPS = [
  { key: "workflows", get label() { return lt("snapshots.snapshot_component_groups.workflows", {}, "Workflows"); }, get hint() { return lt("snapshots.snapshot_component_groups.workflows_hint", {}, "With their folders. Deployed as drafts."); } },
  { key: "templates", get label() { return lt("snapshots.snapshot_component_groups.templates", {}, "Email & SMS templates"); }, get hint() { return lt("snapshots.snapshot_component_groups.templates_hint", {}, "Email templates, SMS templates and snippets."); } },
  { key: "pipelines", get label() { return lt("snapshots.snapshot_component_groups.pipelines", {}, "Pipelines"); }, get hint() { return lt("snapshots.snapshot_component_groups.pipelines_hint", {}, "Pipelines and their stages."); } },
  { key: "calendars", get label() { return lt("snapshots.snapshot_component_groups.calendars", {}, "Calendars"); }, get hint() { return lt("snapshots.snapshot_component_groups.calendars_hint", {}, "Booking calendars and calendar groups (no staff or sync connections)."); } },
  { key: "custom_fields", get label() { return lt("snapshots.snapshot_component_groups.custom_fields", {}, "Custom fields & values"); }, get hint() { return lt("snapshots.snapshot_component_groups.custom_fields_hint", {}, "Custom fields, their folders and custom values."); } },
  { key: "tags", get label() { return lt("snapshots.snapshot_component_groups.tags", {}, "Tags"); }, get hint() { return lt("snapshots.snapshot_component_groups.tags_hint", {}, "Tag names, colours and categories."); } },
  { key: "trigger_links", get label() { return lt("snapshots.snapshot_component_groups.trigger_links", {}, "Trigger links"); }, get hint() { return lt("snapshots.snapshot_component_groups.trigger_links_hint", {}, "New tracking URLs are generated in each sub-account."); } },
  { key: "forms", get label() { return lt("snapshots.snapshot_component_groups.forms", {}, "Forms"); }, get hint() { return lt("snapshots.snapshot_component_groups.forms_hint", {}, "Forms and surveys (notification e-mails are not copied)."); } },
  { key: "smart_lists", get label() { return lt("snapshots.snapshot_component_groups.smart_lists", {}, "Smart lists"); }, get hint() { return lt("snapshots.snapshot_component_groups.smart_lists_hint", {}, "Saved filters only, never the contacts."); } },
  { key: "sites", get label() { return lt("snapshots.snapshot_component_groups.sites", {}, "Sites & funnels"); }, get hint() { return lt("snapshots.snapshot_component_groups.sites_hint", {}, "Copied as unpublished drafts without domains."); } },
];

/** Stats key -> label, used for snapshot contents. */
export const SNAPSHOT_STAT_LABELS = [
  ["workflows_count", "Workflows"],
  ["email_templates_count", "Email templates"],
  ["sms_templates_count", "SMS templates"],
  ["snippets_count", "Snippets"],
  ["pipelines_count", "Pipelines"],
  ["calendars_count", "Calendars"],
  ["calendar_groups_count", "Calendar groups"],
  ["custom_fields_count", "Custom fields"],
  ["custom_values_count", "Custom values"],
  ["tags_count", "Tags"],
  ["trigger_links_count", "Trigger links"],
  ["forms_count", "Forms"],
  ["smart_lists_count", "Smart lists"],
  ["sites_count", "Sites"],
  ["folders_count", "Folders"],
];

export const listSnapshots = (agencyId) =>
  invoke("snapshots", { action: "list", agencyId });

export const createSnapshot = (agencyId, snapshot) =>
  invoke("snapshots", { action: "create", agencyId, snapshot });

export const deploySnapshot = (agencyId, snapshotId, targetSubAccountId, onConflict = "skip") =>
  invoke("snapshots", { action: "deploy", agencyId, snapshotId, targetSubAccountId, onConflict });

export const deploySnapshotMany = (agencyId, snapshotId, targetSubAccountIds, onConflict = "skip") =>
  invoke("snapshots", { action: "deploy_many", agencyId, snapshotId, targetSubAccountIds, onConflict });

export const deleteSnapshot = (agencyId, snapshotId) =>
  invoke("snapshots", { action: "delete", agencyId, snapshotId });

export const createSnapshotShareLink = (agencyId, snapshotId) =>
  invoke("snapshots", { action: "share_link_create", agencyId, snapshotId });

export const revokeSnapshotShareLink = (agencyId, snapshotId) =>
  invoke("snapshots", { action: "share_link_revoke", agencyId, snapshotId });

export const previewSharedSnapshot = (agencyId, token) =>
  invoke("snapshots", { action: "share_preview", agencyId, token });

export const importSharedSnapshot = (agencyId, token) =>
  invoke("snapshots", { action: "share_import", agencyId, token });

/** The link another agency opens to import a snapshot. */
export const snapshotShareUrl = (token) => `${window.location.origin}/snapshots?import=${encodeURIComponent(token)}`;

/** Accepts a full share link or a bare token. */
export function parseShareToken(input) {
  const value = String(input || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.searchParams.get("import") || "";
  } catch {
    return value;
  }
}

/** One-line summary of a deploy result for toasts. */
export function describeDeploy(res) {
  const t = res?.totals || {};
  const parts = [`${t.created || 0} created`];
  if (t.overwritten) parts.push(`${t.overwritten} updated`);
  if (t.skipped) parts.push(`${t.skipped} skipped (already there)`);
  return parts.join(", ");
}
