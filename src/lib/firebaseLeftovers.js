/**
 * The ONLY place the web app still calls Cloud Functions: the callables listed in FIREBASE_LEFTOVERS
 * (src/lib/callableRoutesModel.js), each owned by a port that has not landed yet. Loaded on first use, so the
 * Functions SDK is not in the main bundle. Delete this file when the list is empty (tests/firebase-zero-guard.test.js).
 */
import { getFunctions, httpsCallable } from "firebase/functions";
import app from "@/lib/firebase";
import { tidyCallableError } from "@/lib/errorMessage";
import regions from "../../functions/src/functionRegions.json";

const REGION_OF = new Map();
for (const [region, names] of Object.entries(regions)) {
  if (region.startsWith("_") || !Array.isArray(names)) continue;
  for (const name of names) REGION_OF.set(name, region);
}
const byRegion = new Map();
const functionsFor = (name) => {
  const region = REGION_OF.get(name) || "us-central1";
  if (!byRegion.has(region)) byRegion.set(region, getFunctions(app, region));
  return byRegion.get(region);
};

export async function callFirebaseLeftover(name, data, options) {
  try {
    return await httpsCallable(functionsFor(name), name, options)(data);
  } catch (err) {
    throw tidyCallableError(err);
  }
}
