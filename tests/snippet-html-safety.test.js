/**
 * Stored snippet HTML is untrusted (any team member can save one, and shared snapshots copy snippets between agencies).
 * It must never reach the page through innerHTML / dangerouslySetInnerHTML without the allowlist sanitizer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeHtml } from "../src/components/documents/render/renderModel.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (p) => readFileSync(path.join(root, p), "utf8");

test("the sanitizer removes handlers, scripts and javascript: links from a snippet body", () => {
  const out = sanitizeHtml('<p>Hi</p><img src="x" onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">x</a><svg onload="alert(4)"></svg>');
  assert.ok(!/onerror|onload|<script|javascript:/i.test(out), out);
  assert.match(out, /<p>Hi<\/p>/);
});

test("snippet screens never put a raw body into the page", () => {
  const files = ["src/components/conversations/SnippetsView.jsx", "src/components/snippets/CreateEmailSnippetModal.jsx", "src/components/snippets/DevicePhoneMockup.jsx"];
  for (const f of files) {
    const s = src(f);
    for (const m of s.matchAll(/\.innerHTML\s*=\s*([^;\n]+)/g)) assert.match(m[1], /^sanitizeHtml\(/, `${f}: innerHTML = ${m[1]}`);
    for (const m of s.matchAll(/__html:\s*([^}\n]+)/g)) assert.match(m[1].trim(), /^sanitizeHtml\(/, `${f}: __html: ${m[1]}`);
  }
});
