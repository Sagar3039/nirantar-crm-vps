/**
 * Drop-in replacement for `httpsCallable` from "firebase/functions" that routes each callable to the region it is
 * deployed in. Callables listed under "us-east1" in functions/src/functionRegions.json run there (separate
 * regional Cloud Run CPU quota); everything else is us-central1. Same signature as the SDK function - the first
 * argument (the Functions instance) is ignored in favour of the right regional instance.
 */
import { httpsCallable as sdkHttpsCallable } from "firebase/functions";
import { functions, functionsEast } from "@/lib/firebase";
import regions from "../../functions/src/functionRegions.json";

const EAST = new Set(regions["us-east1"] || []);

export function functionsFor(name) {
  return EAST.has(name) ? functionsEast : functions;
}

export function httpsCallable(_functions, name, options) {
  return sdkHttpsCallable(functionsFor(name), name, options);
}
