import { useParams, useNavigate } from "react-router-dom";
import ImportWizard from "@/components/contacts/ImportWizard";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";
import AccessWall from "@/components/access/AccessWall";
import { Upload } from "lucide-react";
import { useTranslation } from "@/i18n/react";

export default function ContactsImportPage() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation("contacts");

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
        label={t("import.page.access_label")}
        requestKey="contacts:import_contacts"
        accountId={accountId}
        icon={Upload}
        reason={scoped?.isViewer
          ? t("import.page.viewer_locked")
          : t("import.page.role_locked")}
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
