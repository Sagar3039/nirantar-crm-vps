import { Link } from "react-router-dom";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import SuggestionsBoard from "@/components/suggestions/SuggestionsBoard";

/** The suggestions channel in the agency view. Platform admins get a way to the team's console. */
export default function Ideas() {
  const { user } = useAuth();
  return (
    <SuggestionsBoard
      title="Ideas"
      actions={user?.isPlatformAdmin ? <Button asChild size="sm" variant="outline"><Link to="/platform/suggestions"><Settings2 aria-hidden="true" /> Manage Suggestions</Link></Button> : null}
    />
  );
}
