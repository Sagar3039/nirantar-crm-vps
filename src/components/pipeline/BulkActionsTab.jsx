import BulkActionsView from "@/components/contacts/tabs/BulkActionsView";

/**
 * Opportunities > Bulk Actions: CSV imports, bulk edits / deletes of opportunities and "Add to workflow" from the board,
 * live from the moment they start (the shared Bulk Actions view, filtered to this module).
 */
export default function BulkActionsTab({ accountId }) {
  return <BulkActionsView accountId={accountId} module="opportunities" />;
}
