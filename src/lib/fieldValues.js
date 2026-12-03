/**
 * Firestore-style field sentinels without the Firestore SDK (Firebase-zero, docs/vps/FIREBASE_ZERO.md). The VPS record
 * writers (src/lib/vpsRecords.js toVpsPatch) understand deleteField() and serverTimestamp(); arrayUnion / arrayRemove /
 * increment are applied against the stored value by vpsUpdate.
 */
const sentinel = (kind, extra = {}) => Object.freeze({ _methodName: kind, ...extra, isEqual: (o) => Boolean(o) && o._methodName === kind });

export const deleteField = () => sentinel("deleteField");
export const serverTimestamp = () => sentinel("serverTimestamp");
export const arrayUnion = (...values) => sentinel("arrayUnion", { values });
export const arrayRemove = (...values) => sentinel("arrayRemove", { values });
export const increment = (n) => sentinel("increment", { n: Number(n) || 0 });

/** The sentinel's kind ("deleteField", "serverTimestamp", "arrayUnion", ...) or null for a plain value. */
export const sentinelKind = (v) => (v && typeof v === "object" && typeof v._methodName === "string" ? v._methodName : null);

/** `v` applied to the current value of a field (array / number sentinels); plain values unchanged. */
export function resolveFieldValue(v, current) {
  const kind = sentinelKind(v);
  if (kind === "arrayUnion") {
    const base = Array.isArray(current) ? [...current] : [];
    for (const x of v.values) if (!base.some((y) => JSON.stringify(y) === JSON.stringify(x))) base.push(x);
    return base;
  }
  if (kind === "arrayRemove") {
    const drop = v.values.map((x) => JSON.stringify(x));
    return (Array.isArray(current) ? current : []).filter((y) => !drop.includes(JSON.stringify(y)));
  }
  if (kind === "increment") return (Number(current) || 0) + v.n;
  return v;
}
