import { useEffect } from "react";
import { applyHead, headTags, setRobots, NOINDEX } from "@/lib/seo";

/**
 * Keeps search engines out of a screen while it is mounted (<meta name="robots" content="noindex, nofollow">).
 * Used by the signed-in app shells and by private visitor links (checkout, signing, appointment, portal, forms,
 * invitations). firebase.json also sends X-Robots-Tag for those paths; this covers in-app navigation.
 */
export function useNoIndex(active = true) {
  useEffect(() => (active ? setRobots(NOINDEX) : undefined), [active]);
}

/**
 * Title, description, canonical and share tags for a public screen (see headTags in src/lib/seo.js).
 * Pass null while the data is loading. `key` decides when the tags are rebuilt.
 */
export function usePageHead(spec, key) {
  useEffect(() => (spec ? applyHead(headTags(spec)) : undefined), [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
