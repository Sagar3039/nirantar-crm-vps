import { useParams, useNavigate } from "react-router-dom";
import ImportWizard from "@/components/contacts/ImportWizard";

export default function ContactsImportPage() {
  const { accountId } = useParams();
  const navigate = useNavigate();

  const handleClose = () => {
    if (accountId) {
      navigate(`/account/${accountId}/contacts`);
    } else {
      navigate("/contacts");
    }
  };

  const handleComplete = (result) => {
    if (accountId) {
      if (result?.smartListName) {
        navigate(`/account/${accountId}/contacts?smartList=${encodeURIComponent(result.smartListName)}`);
      } else {
        navigate(`/account/${accountId}/contacts`);
      }
    } else {
      if (result?.smartListName) {
        navigate(`/contacts?smartList=${encodeURIComponent(result.smartListName)}`);
      } else {
        navigate("/contacts");
      }
    }
  };

  const handleViewBulkActions = () => {
    if (accountId) {
      navigate(`/account/${accountId}/contacts?tab=Bulk+Actions`);
    } else {
      navigate("/contacts");
    }
  };

  return (
    <ImportWizard
      variant="page"
      accountId={accountId}
      onClose={handleClose}
      onComplete={handleComplete}
      onViewBulkActions={handleViewBulkActions}
    />
  );
}
