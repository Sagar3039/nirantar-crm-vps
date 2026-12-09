import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import ImportHistory from "@/components/contacts/ImportHistory";
import { cn } from "@/lib/utils";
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
  // GoHighLevel's Import page: a new import, or the history of past ones (?view=history opens it).
  const [view, setView] = useState(() => (new URLSearchParams(window.location.search).get("view") === "history" ? "history" : "new"));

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
    <div className="flex h-full min-h-0 flex-col">
      {accountId && (
        <div className="flex shrink-0 items-center gap-1 px-4 pt-3" role="tablist" aria-label={t("import.history.title")}>
          {["new", "history"].map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn("h-8 rounded-lg px-3 text-[13px] font-medium transition-colors", view === v ? "bg-surface-4 text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink-2")}
            >
              {t(`import.history.tab_${v}`)}
            </button>
          ))}
        </div>
      )}
      {view === "history" && accountId ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4"><ImportHistory accountId={accountId} /></div>
      ) : (
        <div className="min-h-0 flex-1">
          <ImportWizard
            variant="page"
            accountId={accountId}
            onClose={handleClose}
            onComplete={handleComplete}
            onViewBulkActions={handleViewBulkActions}
          />
        </div>
      )}
    </div>
  );
}
