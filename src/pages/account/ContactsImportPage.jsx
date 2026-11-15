import { useParams, useNavigate } from "react-router-dom";
import ImportWizard from "@/components/contacts/ImportWizard";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";
import { Page, Section, EmptyState } from "@/components/app/kit";
import { Shield } from "lucide-react";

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
  if (accountId && !hasSubPermission(getScopedUser(user, accountId), "contacts", "import_contacts")) {
    return (
      <Page width="narrow">
        <Section>
          <EmptyState icon={Shield} title="You can't import contacts" body="Importing from CSV is switched off for your role in this sub-account. Ask an admin to change it." />
        </Section>
      </Page>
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
