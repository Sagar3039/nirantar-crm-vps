/** Drops undefined values (what the API would otherwise receive as missing keys). Pure. */
export const cleanData = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
};
