/**
 * Finds hard-coded, user-facing strings in the React app (src/) and counts the translated ones, per file and per module.
 * Used by scripts/i18n-audit.mjs (docs/vps/I18N_AUDIT.md) and by the CI gates in tests/i18n-gates.test.js.
 *
 * What counts as a hard-coded string (a heuristic, tuned to this code base):
 *   text        words between JSX tags:                         <Button>Save</Button>
 *   attr        words in a user-facing JSX attribute:            placeholder="Search", title=, aria-label=, alt=, label=
 *   expr        words in a JSX expression shown as text:         {saving ? "Saving..." : "Save"}
 *   toast       the message of toast(), alert(), confirm():      toast.success("Contact saved")
 *   prop        a label-like property in an object:              { value: "lead", label: "Lead" }
 * Not counted: anything inside t("...") / i18n.t / lt("...") (src/lib/libText.js) / ut("...") (src/utils/utilsText.js) / <Trans>, class names, ids and other code-looking values
 * (all lower-case without spaces, URLs, e-mail addresses), acronyms (SMS, CSV), brand names, symbols and numbers.
 *
 * To leave a string out on purpose (a brand, a sample value, a developer-only screen), put `i18n-ignore` in a comment
 * on the same line or the line above. `i18n-ignore-file` anywhere in a file leaves the whole file out.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";

export const SRC_EXTS = [".jsx", ".js"];

/** JSX attributes whose value is read or shown to the person. */
export const USER_ATTRS = new Set([
  "placeholder", "title", "alt", "aria-label", "aria-description", "aria-placeholder", "aria-roledescription", "aria-valuetext",
  "label", "description", "tooltip", "helperText", "helpText", "hint", "emptyText", "emptyMessage", "emptyLabel", "emptyTitle",
  "confirmText", "confirmLabel", "cancelText", "cancelLabel", "submitLabel", "submitText", "heading", "subtitle", "subTitle",
  "message", "reason", "searchPlaceholder", "actionLabel", "buttonText", "buttonLabel", "noResultsText", "loadingText", "caption",
]);

/** Attributes never shown as text (not even what is nested in them). */
const NEVER_TEXT_ATTRS = new Set(["className", "style", "key", "id", "href", "to", "src", "type", "name", "htmlFor", "role", "variant", "size"]);

/** Object properties that hold a label shown on screen (option lists, column definitions, tabs, menus). */
export const LABEL_PROPS = new Set([
  "label", "title", "description", "placeholder", "helpText", "hint", "tooltip", "heading", "subtitle",
  "emptyText", "emptyLabel", "confirmLabel", "cancelLabel", "submitLabel", "buttonText", "shortLabel", "pluralLabel",
  "desc", "badge", "subLabel", "sublabel",
]);

const TOAST_FNS = new Set(["toast", "alert", "confirm", "prompt"]);
const TOAST_METHODS = new Set(["success", "error", "info", "warning", "message", "loading", "warn"]);
const BRANDS = new Set([
  "whatsapp", "facebook", "instagram", "messenger", "gmail", "outlook", "google", "microsoft", "twilio", "gohighlevel",
  "linkedin", "tiktok", "youtube", "stripe", "razorpay", "zoom", "slack", "zapier", "shopify", "wordpress", "mailgun",
  "sendgrid", "aws", "ses", "nirantar", "inasuitcase", "frannest", "x", "twitter", "pinterest", "calendly", "paypal",
  "telegram", "imessage", "gbp", "ai", "openai", "chatgpt", "claude", "gemini", "highlevel", "ghl", "dlt", "msg91",
]);

const hasWords = (s) => /\p{L}{2,}/u.test(s);
const isCodeLike = (s) => /^[a-z0-9][a-z0-9_.\-/:#@[\]()!]*$/.test(s) || /^[A-Z][A-Z0-9_]+$/.test(s) && s.includes("_");
const isUrlOrEmail = (s) => /^(https?:|mailto:|tel:|\/|\.\/|#)/.test(s) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || /^(www\.)?[\w-]+\.(com|io|in|org|net)(\/\S*)?$/i.test(s);
const isAcronym = (s) => /^[A-Z0-9&+/.\- ]{2,8}$/.test(s) && !/[a-z]/.test(s) && s.replace(/[^A-Z]/g, "").length <= 6;
const isBrand = (s) => s.split(/[\s/&+,()-]+/).filter(Boolean).every((w) => BRANDS.has(w.toLowerCase()));
const isFormatToken = (s) => /^[\s\dDdMmYyHhSsAa:/.\-,]+$/.test(s) && /(yyyy|YYYY|MM|dd|HH|mm)/.test(s); // date-fns patterns

/** Is this a string a person reads? `strict` (JSX text) still counts lower-case words such as "or". */
export function isUserText(raw, { strict = false } = {}) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s || !hasWords(s)) return false;
  if (isUrlOrEmail(s) || isAcronym(s) || isBrand(s) || isFormatToken(s)) return false;
  if (/^\{\{[^}]+\}\}$/.test(s)) return false;
  if (/^&[a-z]+;$/.test(s)) return false;
  if (!strict && isCodeLike(s)) return false;
  if (!strict && /^[\w-]+(\s+[\w-:/[\]]+)*$/.test(s) && /(^|\s)(flex|grid|px-|py-|text-|bg-|w-|h-|border|rounded|items-|justify-|gap-|mt-|mb-)/.test(s)) return false; // class lists
  return true;
}

function ignoredLines(comments) {
  const lines = new Set();
  let file = false;
  for (const c of comments || []) {
    if (c.value.includes("i18n-ignore-file")) file = true;
    else if (c.value.includes("i18n-ignore")) {
      for (let l = c.loc.start.line; l <= c.loc.end.line; l++) { lines.add(l); lines.add(l + 1); }
    }
  }
  return { lines, file };
}

const KEYS_SKIP = new Set(["loc", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "range"]);

function walk(node, parent, visit) {
  if (!node || typeof node.type !== "string") return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (KEYS_SKIP.has(key)) continue;
    const v = node[key];
    if (Array.isArray(v)) { for (const child of v) if (child && typeof child.type === "string") walk(child, node, visit); }
    else if (v && typeof v.type === "string") walk(v, node, visit);
  }
}

const calleeName = (callee) => {
  if (!callee) return "";
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && !callee.computed) {
    const obj = callee.object.type === "Identifier" ? callee.object.name : callee.object.type === "MemberExpression" && !callee.object.computed ? callee.object.property.name : "";
    return `${obj}.${callee.property.name}`;
  }
  return "";
};

const isTranslateCall = (node) => {
  if (node.type !== "CallExpression") return false;
  const n = calleeName(node.callee);
  return n === "t" || n.endsWith(".t") || n === "i18next.t" || n === "tr" || n === "lt" || n === "ut";
};

/** String pieces of an expression that would be shown: literals, template text, both branches of ?: and ||/&&/??. */
function shownStrings(expr, out = []) {
  if (!expr) return out;
  switch (expr.type) {
    case "StringLiteral": out.push({ value: expr.value, node: expr }); break;
    case "TemplateLiteral": {
      const text = expr.quasis.map((q) => q.value.cooked ?? q.value.raw).join(" ");
      if (hasWords(text)) out.push({ value: text, node: expr });
      break;
    }
    case "ConditionalExpression": shownStrings(expr.consequent, out); shownStrings(expr.alternate, out); break;
    case "LogicalExpression": if (expr.operator !== "&&") shownStrings(expr.left, out); shownStrings(expr.right, out); break;
    case "BinaryExpression": if (expr.operator === "+") { shownStrings(expr.left, out); shownStrings(expr.right, out); } break;
    case "JSXExpressionContainer": shownStrings(expr.expression, out); break;
    default: break;
  }
  return out;
}

/**
 * Scan one file's source. Returns { findings: [{ line, kind, text }], translated, ignoredFile, parseError }.
 * `translated` counts t("...") calls with a literal key and <Trans i18nKey=...>: the strings already going through i18n.
 */
export function scanSource(code, file = "file.jsx") {
  let ast;
  try {
    ast = parse(code, { sourceType: "module", plugins: ["jsx"], errorRecovery: true });
  } catch (err) {
    return { findings: [], translated: 0, usedKeys: [], namespaces: [], ignoredFile: false, parseError: String(err.message || err) };
  }
  const { lines, file: ignoredFile } = ignoredLines(ast.comments);
  const findings = [];
  let translated = 0;
  const usedKeys = []; // [{ key, line }] for t("literal") calls
  const namespaces = []; // useTranslation("ns") / useTranslation(["ns", ...])
  const add = (node, kind, text, strict = false) => {
    const line = node.loc?.start?.line || 0;
    if (lines.has(line)) return;
    if (!isUserText(text, { strict })) return;
    findings.push({ line, kind, text: String(text).replace(/\s+/g, " ").trim().slice(0, 80) });
  };

  walk(ast.program, null, (node, parent) => {
    // Everything inside t(...) / <Trans> is already translated (keys, defaultValue, interpolation values).
    if (isTranslateCall(node)) {
      const a0 = node.arguments[0];
      if (a0 && (a0.type === "StringLiteral" || a0.type === "TemplateLiteral" || a0.type === "ArrayExpression")) translated++;
      // lt("key", values, "English") (src/lib/libText.js, plain modules) always reads the `lib` namespace
      // and ut("key", values, "English") (src/utils/utilsText.js) the `utils` namespace
      const callee = calleeName(node.callee);
      const plainNs = String(a0?.value ?? "").includes(":") ? "" : { lt: "lib", ut: "utils" }[callee] || "";
      if (a0?.type === "StringLiteral") usedKeys.push({ key: plainNs ? `${plainNs}:${a0.value}` : a0.value, line: a0.loc?.start?.line || 0 });
      return false;
    }
    if (node.type === "JSXElement" && node.openingElement.name.type === "JSXIdentifier" && ["Trans", "Tr"].includes(node.openingElement.name.name)) {
      translated++;
      // <Tr k="actions.close" ns="common" />: the key is checked like a t() call
      if (node.openingElement.name.name === "Tr") {
        const prop = (n) => node.openingElement.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === n)?.value;
        const k = prop("k"); const ns = prop("ns");
        if (k?.type === "StringLiteral") usedKeys.push({ key: `${ns?.type === "StringLiteral" ? ns.value : "common"}:${k.value}`, line: k.loc?.start?.line || 0 });
      }
      return false;
    }
    // Never user text: class names, styles, keys, test ids, imports.
    if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") return false;
    if (node.type === "JSXAttribute") {
      const name = node.name.type === "JSXNamespacedName" ? `${node.name.namespace.name}:${node.name.name.name}` : node.name.name;
      if (NEVER_TEXT_ATTRS.has(name)) return false;
      // Other attributes: their own strings are code (variant="outline"), but JSX, option lists and t() calls inside
      // them are walked (action={<Button>Retry</Button>}, items={[{ label: "Open" }]}).
      if (!USER_ATTRS.has(name)) return true;
      const v = node.value;
      if (!v) return false;
      for (const s of shownStrings(v.type === "StringLiteral" ? v : v.type === "JSXExpressionContainer" ? v.expression : null)) add(s.node, "attr", s.value);
      return v.type === "JSXExpressionContainer"; // count the t() calls inside
    }
    if (node.type === "JSXText") {
      add(node, "text", node.value, true);
      return false;
    }
    if (node.type === "JSXExpressionContainer" && parent && (parent.type === "JSXElement" || parent.type === "JSXFragment")) {
      for (const s of shownStrings(node.expression)) add(s.node, "expr", s.value);
      // keep walking: nested JSX inside a condition, .map callbacks
      return true;
    }
    if (node.type === "CallExpression") {
      const n = calleeName(node.callee);
      if (n === "useTranslation" || n === "withTranslation" || n === "getFixedT" || n.endsWith(".getFixedT")) {
        const a = n.endsWith("getFixedT") ? node.arguments[1] : node.arguments[0];
        if (a?.type === "StringLiteral") namespaces.push(a.value);
        if (a?.type === "ArrayExpression") for (const e of a.elements) if (e?.type === "StringLiteral") namespaces.push(e.value);
      }
      const [obj, method] = n.includes(".") ? n.split(".") : [n, ""];
      const isToast = (TOAST_FNS.has(n)) || (obj === "window" && TOAST_FNS.has(method)) || (obj === "toast" && TOAST_METHODS.has(method));
      if (isToast) {
        for (const s of shownStrings(node.arguments[0])) add(s.node, "toast", s.value);
        const opts = node.arguments[1];
        if (opts?.type === "ObjectExpression") {
          for (const p of opts.properties) {
            if (p.type === "ObjectProperty" && !p.computed && ["description", "title"].includes(p.key.name || p.key.value)) {
              for (const s of shownStrings(p.value)) add(s.node, "toast", s.value);
            }
          }
        }
      }
      return true;
    }
    if (node.type === "ObjectProperty" && !node.computed) {
      const key = node.key.type === "Identifier" ? node.key.name : node.key.type === "StringLiteral" ? node.key.value : "";
      if (LABEL_PROPS.has(key)) for (const s of shownStrings(node.value)) add(s.node, "prop", s.value);
      if (key === "className" || key === "style") return false;
      return true;
    }
    return true;
  });
  return { findings, translated, usedKeys, namespaces: [...new Set(namespaces)], ignoredFile, parseError: null };
}

/** Which CRM module a file belongs to (for the per-module table and coverage). */
export function moduleOf(rel) {
  const f = rel.replace(/\\/g, "/");
  const base = path.posix.basename(f).replace(/\.(jsx?|mjs)$/, "");
  if (f.startsWith("src/components/ui/")) return "ui-primitives";
  if (f.startsWith("src/i18n/") || f.startsWith("src/components/i18n/")) return "i18n";
  if (/^src\/components\/(conversations)\//.test(f) || /^src\/pages\/account\/Conversations\b/.test(f) || f === "src/components/contacts/ConversationPanel.jsx") return "conversations";
  if (/^src\/components\/contacts\//.test(f) || /^src\/pages\/(account\/)?(Contacts|AccountContacts|ContactDetail|ContactsImportPage)\b/.test(f) || base === "ContactDetailDrawer") return "contacts";
  if (/^src\/components\/(common|shared|dialogs?)\//.test(f) || /^src\/components\/[A-Z][^/]*Dialog\.jsx$/.test(f)) return "common";
  if (/^src\/components\/(Layout|SubAccountLayout|PlatformLayout|AgencyLayout|.*Sidebar|.*Header|.*TopBar)/.test(f)) return "app-shell";
  let m = f.match(/^src\/components\/([^/]+)\//);
  if (m) return m[1];
  m = f.match(/^src\/pages\/(platform|public|portal|landing|account)\//);
  if (m) return m[1] === "account" ? `account:${base}` : m[1];
  if (f.startsWith("src/pages/")) return "pages";
  if (f.startsWith("src/components/")) return "app-shell";
  m = f.match(/^src\/([^/]+)\//);
  return m ? m[1] : "app";
}

function listFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) listFiles(full, out);
    else if (SRC_EXTS.includes(path.extname(name))) out.push(full);
  }
  return out;
}

/** Scan src/ (minus the i18n runtime itself). Returns { files: [{ file, module, hardcoded, translated, findings }] }. */
export function scanProject(root) {
  const src = path.join(root, "src");
  const files = [];
  for (const full of listFiles(src)) {
    const rel = path.relative(root, full).replace(/\\/g, "/");
    if (rel.startsWith("src/i18n/")) continue;
    const r = scanSource(readFileSync(full, "utf8"), rel);
    if (r.ignoredFile) continue;
    files.push({ file: rel, module: moduleOf(rel), hardcoded: r.findings.length, translated: r.translated, findings: r.findings, usedKeys: r.usedKeys, namespaces: r.namespaces, parseError: r.parseError });
  }
  files.sort((a, b) => a.file.localeCompare(b.file));
  return { files };
}

/** Per-module totals: files, clean files, hard-coded strings, translated strings, coverage % (translated / both). */
export function summarize(files) {
  const mods = new Map();
  for (const f of files) {
    const m = mods.get(f.module) || { module: f.module, files: 0, clean: 0, hardcoded: 0, translated: 0 };
    m.files++;
    if (f.hardcoded === 0) m.clean++;
    m.hardcoded += f.hardcoded;
    m.translated += f.translated;
    mods.set(f.module, m);
  }
  const pct = (t, h) => (t + h === 0 ? 100 : Math.round((1000 * t) / (t + h)) / 10);
  const rows = [...mods.values()].map((m) => ({ ...m, coverage: pct(m.translated, m.hardcoded) }));
  rows.sort((a, b) => b.hardcoded - a.hardcoded || a.module.localeCompare(b.module));
  const total = rows.reduce((acc, m) => ({ files: acc.files + m.files, clean: acc.clean + m.clean, hardcoded: acc.hardcoded + m.hardcoded, translated: acc.translated + m.translated }), { files: 0, clean: 0, hardcoded: 0, translated: 0 });
  total.coverage = pct(total.translated, total.hardcoded);
  total.usingI18n = files.filter((f) => f.translated > 0).length;
  return { modules: rows, total };
}
