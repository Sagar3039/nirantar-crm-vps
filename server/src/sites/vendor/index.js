/** The vendored Firebase site helpers (CommonJS) for the ESM server. */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const B = require("./blocks.cjs");
export const S = require("./seo.cjs");
