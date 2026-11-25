import { Navigate, useParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { supportHome } from "@/lib/supportModel";
import NoSubAccountAssigned from "@/components/NoSubAccountAssigned";

/** /support/:requestId: the address used in notifications. It names no account; it opens the reader's own support page. */
export default function SupportLink() {
  const { requestId } = useParams();
  const { user } = useAuth();
  const to = supportHome(user, requestId);
  return to ? <Navigate to={to} replace /> : <NoSubAccountAssigned />;
}
