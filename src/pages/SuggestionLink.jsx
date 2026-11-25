import { Navigate, useParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { suggestionHome } from "@/lib/suggestionModel";
import NoSubAccountAssigned from "@/components/NoSubAccountAssigned";

/**
 * /suggestions and /suggestions/:ideaId: the address used in share links and notifications. It names no account, so it
 * can be sent to anyone; here it becomes the board of whoever opened it (agency page, or their own sub-account).
 */
export default function SuggestionLink() {
  const { ideaId } = useParams();
  const { user } = useAuth();
  const to = suggestionHome(user, ideaId);
  return to ? <Navigate to={to} replace /> : <NoSubAccountAssigned />;
}
