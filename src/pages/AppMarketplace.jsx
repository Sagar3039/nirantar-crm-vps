import { Navigate } from "react-router-dom";

/** Removed: this page only showed placeholder content. Old links go to the dashboard (route removal proposed in integration-proposals/agency.md). */
export default function AppMarketplace() {
  return <Navigate to="/dashboard" replace />;
}
