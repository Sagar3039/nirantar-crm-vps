import { useParams, useNavigate } from "react-router-dom";
import ImportWizard from "@/components/contacts/ImportWizard";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";
import AccessWall from "@/components/access/AccessWall";
import { Upload } from "lucide-react";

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

  // My Staff > Contacts > "Import contacts from CSV" (the database rules refuse imported contacts without it).
  const { user } = useAuth();
  const scoped = getScopedUser(user, accountId);
  if (accountId && !hasSubPermission(scoped, "contacts", "import_contacts")) {
    return (
      <AccessWall
        label="Import contacts"
        requestKey="contacts:import_contacts"
        accountId={accountId}
        icon={Upload}
        reason={scoped?.isViewer
          ? "Viewers can look but not change anything, so importing contacts from a CSV is locked for you."
          : "Importing contacts from a CSV is switched off for your role in this sub-account."}
        backTo={`/account/${accountId}/contacts`}
      />
    );
  }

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
