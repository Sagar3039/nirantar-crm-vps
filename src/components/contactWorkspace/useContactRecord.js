/**
 * The contact panel's data: this ONE contact (never the sub-account's list: FranNest has 79k), the sub-account's
 * custom-field schema (fields + folders, loaded once per sub-account and shared by every panel) and the field-level
 * saves of the inline edits.
 *
 *   const rec = useContactRecord({ accountId, contact, onContactUpdated });
 *   rec.contact        the record shown (optimistic: an edit shows at once, a failed save puts the old value back)
 *   rec.saveFields(patch, { checkDuplicate }) -> { ok, error }   error: "duplicate" | "failed" (+ message)
 *   rec.schema         { fields, folders, loading }
 *   rec.changeTags({ add, remove }) -> { ok }
 *   rec.mergeLocal(patch)  show a value the server saved itself (the email verification result)
 *   rec.subAccount     the sub-account (tags_meta, deduplication settings, country / time zone defaults)
 *
 * Saves go through contactsWrite.updateContact with ONLY the changed keys (dotted for custom fields and DND), so a value
 * changed elsewhere meanwhile, or an opt-out recorded by the server, is never overwritten by this panel.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { changeContactTags, updateContact } from "@/lib/contactsWrite";
import { pgContactsByKeys, pgGetContact } from "@/lib/contactsApi";
import { listSchemaRecords } from "@/lib/customSchema";
import { vpsRequest } from "@/lib/vpsRecords";
import { checkContactDuplicates } from "@/utils/validation";
import { applyPatch } from "./panelModel";

const schemaCache = new Map(); // accountId -> Promise<{ fields, folders }>
const accountCache = new Map(); // accountId -> Promise<subAccount | null>

/** The sub-account's custom fields and folders, once per sub-account (a failed load is retried next time). */
export function loadSchema(accountId) {
  if (!schemaCache.has(accountId)) {
    const p = listSchemaRecords(accountId)
      .then((r) => ({ fields: r.fields || [], folders: r.folders || [] }))
      .catch((err) => { schemaCache.delete(accountId); throw err; });
    schemaCache.set(accountId, p);
  }
  return schemaCache.get(accountId);
}

/** Forget the cached schema (a field or folder was added in Settings meanwhile). */
export const forgetSchema = (accountId) => schemaCache.delete(accountId);

/** Forget the cached sub-account (its country / time zone defaults or deduplication settings changed meanwhile). */
export const forgetSubAccount = (accountId) => accountCache.delete(accountId);

function loadSubAccount(accountId) {
  if (!accountCache.has(accountId)) {
    accountCache.set(accountId, vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}`)
      .then((r) => (r?.subAccount ? { ...r.subAccount, id: accountId } : null))
      .catch(() => { accountCache.delete(accountId); return null; }));
  }
  return accountCache.get(accountId);
}

export default function useContactRecord({ accountId, contact: given, onContactUpdated }) {
  const [contact, setContact] = useState(given || null);
  const [schema, setSchema] = useState({ fields: [], folders: [], loading: true, error: false });
  const [subAccount, setSubAccount] = useState(null);
  const live = useRef(given || null); // the latest record, for saves that run one after another
  const contactId = given?.id || null;

  // A new contact, or a newer copy of this one from the page: show it.
  useEffect(() => {
    if (!given) return;
    setContact((prev) => (prev?.id === given.id ? { ...prev, ...given } : given));
    live.current = live.current?.id === given.id ? { ...live.current, ...given } : given;
  }, [given]);

  // The full record of this contact (the inbox may hold a slimmer copy): read once per contact.
  useEffect(() => {
    if (!accountId || !contactId) return undefined;
    let alive = true;
    pgGetContact(accountId, contactId)
      .then((full) => {
        if (!alive || !full) return;
        live.current = { ...live.current, ...full };
        setContact((prev) => ({ ...(prev || {}), ...full }));
      })
      .catch((err) => console.warn("Contact could not be loaded:", err?.code || err?.message));
    return () => { alive = false; };
  }, [accountId, contactId]);

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    setSchema((s) => ({ ...s, loading: true }));
    loadSchema(accountId)
      .then((r) => { if (alive) setSchema({ ...r, loading: false, error: false }); })
      .catch(() => { if (alive) setSchema({ fields: [], folders: [], loading: false, error: true }); });
    loadSubAccount(accountId).then((s) => { if (alive) setSubAccount(s); });
    return () => { alive = false; };
  }, [accountId]);

  /** Another contact with this phone / email (asked by those two keys, never by reading the list). */
  const findDuplicate = useCallback(async ({ phone, email }) => {
    const dedup = subAccount?.deduplication_settings;
    if (dedup?.allow_duplicates === true) return null;
    let contacts = [];
    try {
      contacts = await pgContactsByKeys(accountId, { emails: [email], phones: [phone] });
    } catch (err) {
      console.warn("Duplicate contacts could not be checked:", err?.code || err?.message); // never blocks saving
    }
    const r = checkContactDuplicates({ phone, email, excludeContactId: contactId, contacts, deduplicationSettings: dedup });
    return r.hasDuplicate ? r.message : null;
  }, [accountId, contactId, subAccount]);

  /**
   * Save a patch (top-level or dotted keys). The panel shows it at once; on failure the previous record comes back.
   * checkDuplicate: { phone?, email? } to refuse a value another contact already has (the contact page's rule).
   */
  const saveFields = useCallback(async (patch, { checkDuplicate = null } = {}) => {
    if (!accountId || !contactId || !patch || !Object.keys(patch).length) return { ok: true };
    if (checkDuplicate) {
      const prev = live.current || {};
      const message = await findDuplicate({ phone: checkDuplicate.phone ?? prev.phone ?? "", email: checkDuplicate.email ?? prev.email ?? "" });
      if (message) return { ok: false, error: "duplicate", message };
    }
    const before = live.current;
    const after = applyPatch(before, patch);
    live.current = after;
    setContact(after);
    try {
      await updateContact(accountId, contactId, patch);
      onContactUpdated?.(after);
      return { ok: true };
    } catch (err) {
      // put back only what this save changed (another save may have landed meanwhile)
      const keys = Object.keys(patch).map((k) => k.split(".")[0]);
      const restored = { ...live.current };
      for (const k of keys) restored[k] = before?.[k];
      live.current = restored;
      setContact(restored);
      return { ok: false, error: "failed", message: err?.message || "" };
    }
  }, [accountId, contactId, findDuplicate, onContactUpdated]);

  /** Show a value the server already saved (e.g. the email verification result). */
  const mergeLocal = useCallback((patch) => {
    live.current = applyPatch(live.current, patch);
    setContact(live.current);
    onContactUpdated?.(live.current);
  }, [onContactUpdated]);

  /**
   * Add / remove tags as a change (like the contact page), not by writing the whole list: a tag a workflow added
   * meanwhile stays. -> { ok }
   */
  const changeTags = useCallback(async ({ add = [], remove = [] }) => {
    if (!accountId || !contactId || (!add.length && !remove.length)) return { ok: true };
    const before = live.current;
    const lower = new Set(remove.map((x) => String(x).toLowerCase()));
    const kept = (Array.isArray(before?.tags) ? before.tags : []).filter((x) => !lower.has(String(x).toLowerCase()));
    const after = { ...before, tags: [...kept, ...add] };
    live.current = after;
    setContact(after);
    try {
      await changeContactTags(accountId, contactId, { add, remove });
      onContactUpdated?.(after);
      return { ok: true };
    } catch (err) {
      live.current = { ...live.current, tags: before?.tags || [] };
      setContact(live.current);
      return { ok: false, message: err?.message || "" };
    }
  }, [accountId, contactId, onContactUpdated]);

  return { contact, saveFields, changeTags, mergeLocal, schema, subAccount };
}
