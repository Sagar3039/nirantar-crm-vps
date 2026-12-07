import { Link } from "react-router-dom";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import SuggestionsBoard from "@/components/suggestions/SuggestionsBoard";
import { useTranslation } from "@/i18n/react";

/** The suggestions channel in the agency view. Platform admins get a way to the team's console. */
export default function Ideas() {
  const { user } = useAuth();
  const { t } = useTranslation("pages");
  return (
    <SuggestionsBoard
      title={t("agency.ideas.title")}
      actions={user?.isPlatformAdmin ? <Button asChild size="sm" variant="outline"><Link to="/platform/suggestions"><Settings2 aria-hidden="true" /> {t("agency.ideas.manage")}</Link></Button> : null}
    />
  );
}
