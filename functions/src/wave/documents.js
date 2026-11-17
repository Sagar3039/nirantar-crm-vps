/**
 * Wave module "documents": Documents & Contracts (proposals, contracts, e-signature). Every export here is
 * re-exported from functions/index.js automatically. The feature code lives in functions/src/documents/.
 */
const modules = [require("../documents/api")];

const merged = {};
for (const mod of modules) {
  for (const [name, fn] of Object.entries(mod.cloudFunctions || {})) {
    if (merged[name]) throw new Error(`Duplicate documents Cloud Function "${name}".`);
    merged[name] = fn;
  }
}

module.exports = merged;
