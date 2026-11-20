/**
 * Lets error reports say which signed-in person was affected: the report carries their ID token and the server
 * records only the verified user id from it. Imported by the signed-in app (src/App.jsx), never by the light
 * marketing / visitor pages, because it needs Firebase Auth.
 */
import { auth } from "@/lib/firebase";
import { setErrorReportingIdentity } from "@/lib/errorReporting";

setErrorReportingIdentity({
  getIdToken: async () => (await auth.currentUser?.getIdToken?.()) || "",
});
