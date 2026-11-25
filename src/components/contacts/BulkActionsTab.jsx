import { useCallback, useEffect, useState } from "react";
import { listScopedUpTo } from "@/lib/tenantScope";
import BulkActionsView from "@/components/contacts/tabs/BulkActionsView";

/**
 * "Bulk Actions" tab of the agency-level Contacts page. It shows exactly the same server-run log as the
 * sub-account Contacts page (one implementation, so the two can never disagree).
 */
export default function BulkActionsTab() {
  // The log only needs to know a sub-account (that of a contact in reach), so one contact is enough.
  const [contacts, setContacts] = useState([]);
  const load = useCallback(async () => {
    try {
      setContacts(await listScopedUpTo("Contact", 1));
    } catch (err) {
      console.warn("Could not load contacts for bulk tools:", err);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  return <BulkActionsView contacts={contacts} onDone={load} />;
}
