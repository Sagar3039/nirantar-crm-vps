import SmartListsView from "@/components/contacts/tabs/SmartListsView";
import { useParams, useNavigate } from "react-router-dom";

export default function SmartListsTab({ accountId: propAccountId, contacts = [] }) {
  const params = useParams();
  const navigate = useNavigate();
  const accountId = propAccountId || params.accountId;

  return (
    <SmartListsView
      accountId={accountId}
      contacts={contacts}
      onOpenList={(name) => {
        if (accountId) {
          navigate(`/account/${accountId}/contacts?smartList=${encodeURIComponent(name)}`);
        } else {
          navigate(`/contacts?tab=contacts&smartList=${encodeURIComponent(name)}`);
        }
      }}
    />
  );
}
