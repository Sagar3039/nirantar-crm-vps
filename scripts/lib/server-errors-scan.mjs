/**
 * Finds the error messages the API server can send to people (docs/vps/I18N.md, "Server errors").
 * A message is a sentence (starts with a capital letter, ends with . ? or !) written as a string or template literal
 *   anywhere inside a `throw` statement: new HttpError/InputError/CallableError/BillingError, or a helper such as
 *   bad(), fail(), notFound() that builds one. A plain `new Error(...)` is skipped (it becomes the generic 500).
 * Templates become patterns: each ${...} is a captured value named after its expression.
 *   scanServerErrors(serverSrcDir) -> { exact: Map<message, files[]>, templates: Map<english, { regex, params, files }> }
 * Vendored code (any "vendor" folder) is skipped.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";

const SENTENCE = /^[A-Z][\s\S]*[.?!]$/;
const PLAIN_ERRORS = new Set(["Error", "TypeError", "RangeError", "SyntaxError"]);
const GLOBALS = new Set(["Math", "String", "Number", "JSON", "Object", "Array", "Date"]);

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "vendor" || name === "node_modules") continue;
      walkFiles(p, out);
    } else if (/\.(m?js)$/.test(name)) out.push(p);
  }
  return out;
}

function children(node) {
  const out = [];
  for (const k of Object.keys(node)) {
    if (k === "loc" || k === "start" || k === "end" || k === "extra" || k.endsWith("Comments")) continue;
    const v = node[k];
    if (Array.isArray(v)) for (const c of v) { if (c && typeof c.type === "string") out.push(c); }
    else if (v && typeof v.type === "string") out.push(v);
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A short value name for ${expr}: the identifier or property name, else v<n>. */
function paramName(expr, i) {
  if (expr.type === "Identifier") return expr.name;
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") return expr.property.name;
  if (expr.type === "CallExpression" || expr.type === "OptionalCallExpression") {
    const c = expr.callee;
    const head = c.type === "MemberExpression" ? c.object : c;
    if (head.type === "Identifier" && GLOBALS.has(head.name)) return expr.arguments[0] ? paramName(expr.arguments[0], i) : `v${i + 1}`;
    if (c.type === "MemberExpression") return paramName(c.object, i);
    return paramName(c, i);
  }
  if (expr.type === "BinaryExpression" || expr.type === "LogicalExpression") return paramName(expr.left, i);
  if (expr.type === "OptionalMemberExpression" && expr.property.type === "Identifier") return expr.property.name;
  return `v${i + 1}`;
}

/** english "A {{what}} b." + regex ^A (.+?) b\.$ + params, or null when the fixed text is too short to be safe. */
export function templatePattern(quasis, expressions) {
  const fixed = quasis.map((q) => q.value.cooked ?? q.value.raw);
  const letters = fixed.join("").replace(/[^A-Za-z]/g, "");
  if (letters.length < 12) return null;
  const used = new Set();
  const params = expressions.map((e, i) => {
    let n = paramName(e, i).replace(/[^A-Za-z0-9_]/g, "") || `v${i + 1}`;
    while (used.has(n)) n += "_";
    used.add(n);
    return n;
  });
  let english = fixed[0];
  let re = "^" + escapeRe(fixed[0]);
  params.forEach((p, i) => {
    english += `{{${p}}}` + fixed[i + 1];
    re += "([\\s\\S]+?)" + escapeRe(fixed[i + 1]);
  });
  return { english, regex: re + "$", params };
}


export function scanServerErrors(serverSrcDir) {
  const exact = new Map();
  const templates = new Map();
  const add = (map, k, v, file) => {
    const cur = map.get(k);
    if (cur) { if (!cur.files.includes(file)) cur.files.push(file); }
    else map.set(k, { ...v, files: [file] });
  };
  for (const file of walkFiles(serverSrcDir)) {
    const rel = path.relative(serverSrcDir, file).split(path.sep).join("/");
    let ast;
    try {
      ast = parse(readFileSync(file, "utf8"), { sourceType: "unambiguous", plugins: ["importAttributes", "topLevelAwait"], errorRecovery: true });
    } catch { continue; }
    const collect = (node) => {
      if (node.type === "StringLiteral") {
        if (SENTENCE.test(node.value)) add(exact, node.value, {}, rel);
        return;
      }
      if (node.type === "TemplateLiteral") {
        if (!node.expressions.length) {
          const v = node.quasis[0].value.cooked;
          if (SENTENCE.test(v)) add(exact, v, {}, rel);
          return;
        }
        const first = node.quasis[0].value.cooked ?? "";
        const last = node.quasis[node.quasis.length - 1].value.cooked ?? "";
        // A sentence: starts with a capital (or with a value) and ends with . ? or !
        if (/[.?!]$/.test(last) && (/^[A-Z]/.test(first) || first === "")) {
          const p = templatePattern(node.quasis, node.expressions);
          if (p) add(templates, p.english, { regex: p.regex, params: p.params }, rel);
        }
        return;
      }
      // Nested functions inside a throw (callbacks) are not messages of this throw; plain Errors become the generic 500.
      if (/Function/.test(node.type)) return;
      if (node.type === "NewExpression" && node.callee.type === "Identifier" && PLAIN_ERRORS.has(node.callee.name)) return;
      for (const c of children(node)) collect(c);
    };
    const visit = (node) => {
      if (node.type === "ThrowStatement") { collect(node.argument); return; }
      for (const c of children(node)) visit(c);
    };
    visit(ast.program);
  }
  return { exact, templates };
}
