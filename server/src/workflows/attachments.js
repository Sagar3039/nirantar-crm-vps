/**
 * Media Storage files attached to a workflow's email / SMS / WhatsApp step (cfg.attachments: [{ media_id, name, ... }],
 * the builder's MessageComposer). The id is all that is trusted: the file is looked up in the run's own sub-account, so
 * a step can never send another sub-account's file. Email carries the file itself (the same 5 files of 5 MB as bulk
 * email); a text carries its link, which the phone provider fetches.
 */
import { AudienceError, loadAttachments, resolveAttachments } from "../email/sending.js";
import { filesConfig, stableUrl } from "../files/store.js";
import { failStep } from "./model.js";

const filesOf = (services) => services?.files || filesConfig(process.env);

/** -> [{ media_id, name, path, content_type, size }] in the step's order; a missing / too large file fails the step. */
export async function attachedFiles(db, run, cfg) {
  const ids = [...new Set((Array.isArray(cfg.attachments) ? cfg.attachments : []).map((a) => String(a?.media_id || a?.id || "")).filter(Boolean))];
  if (!ids.length) return [];
  let found;
  try {
    found = await resolveAttachments(db, run.automation.sub_account_id, ids.map((id) => ({ media_id: id })));
  } catch (err) {
    if (!(err instanceof AudienceError)) throw err;
    return failStep(`Not sent: ${err.message}`);
  }
  const files = ids.map((id) => found.find((f) => f.media_id === id)).filter(Boolean);
  const gone = files.find((f) => !f.path);
  if (gone) failStep(`Not sent: the attached file "${gone.name}" is no longer in Media Storage.`);
  return files;
}

/** The files as the conversation entry keeps them, with a link the phone provider can fetch (forText: it must be https). */
export function mediaLinks(services, files, { forText = true } = {}) {
  if (!files.length) return [];
  const cfg = filesOf(services);
  const out = files.map((f) => ({ path: f.path, url: stableUrl(cfg, f.path, { absolute: true }), name: f.name, content_type: f.content_type, size: f.size }));
  if (forText && out.some((f) => !/^https:\/\//i.test(f.url))) failStep("Not sent: files can't be sent by text message from here yet. Remove them from the step, or send a link instead.");
  return out;
}

/** The bytes, for the email service. */
export async function emailFiles(services, files) {
  if (!files.length) return [];
  try {
    return await loadAttachments(filesOf(services), files);
  } catch (err) {
    return failStep(`Not sent: ${err?.missing ? err.message : "an attached file could not be read."}`);
  }
}
