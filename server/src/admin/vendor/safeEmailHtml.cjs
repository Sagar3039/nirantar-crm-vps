/**
 * Rewrites tenant-written email HTML into a small, canonical subset, for emails where that HTML sits next to a
 * one-time credential (a set / reset-password link).
 *
 * Why not just check the template: mail clients each parse HTML their own way (Outlook renders conditional comments,
 * an unclosed quote swallows whatever follows it, CSS attribute selectors can read an href and load a remote URL per
 * match). So nothing of the original markup is passed through. The input is tokenized and written out again as:
 *   - allow-listed tags only; unknown tags are unwrapped (their text stays), and script / style / form controls /
 *     svg / iframe / object and the like are dropped together with their content; comments and doctypes are dropped;
 *   - allow-listed attributes only, every value double-quoted and escaped; URLs must be http(s) / mailto / tel;
 *   - text with "<" and ">" escaped.
 * Whatever a client's parser does with that output, tag and attribute boundaries are the ones written here.
 *
 * Hooks (both see the raw template source, before escaping):
 *   text(raw, { inLink })  -> the HTML to emit for a run of text (default: escaped as is); inLink: inside an <a href>
 *   attr(tag, name, raw)   -> the attribute's value, or null to drop the attribute (default: unchanged)
 */

const VOID_TAGS = new Set(["br", "hr", "img", "col", "wbr"]);
const ALLOWED_TAGS = new Set([
  "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite",
  "code", "col", "colgroup", "dd", "del", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font", "footer",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "nav", "ol", "p",
  "pre", "q", "s", "samp", "section", "small", "span", "strike", "strong", "sub", "sup", "table", "tbody", "td",
  "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var", "wbr",
]);
const RENAMED_TAGS = new Map([["body", "div"]]); // keeps the background / font a template sets on <body>
// Content is not markup: dropped up to the matching end tag, without looking for tags inside.
const RAW_TEXT_TAGS = new Set(["script", "style", "title", "textarea", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
// Dropped with everything inside them.
const DROPPED_CONTAINERS = new Set(["svg", "math", "select", "datalist", "object", "applet", "template", "audio", "video", "canvas", "frameset", "map"]);

const GLOBAL_ATTRS = new Set([
  "style", "class", "id", "title", "dir", "lang", "align", "valign", "width", "height", "bgcolor", "color", "border",
  "cellpadding", "cellspacing", "colspan", "rowspan", "role", "face", "size", "nowrap",
]);
const TAG_ATTRS = new Map([
  ["a", new Set(["href", "target", "rel", "name"])],
  ["img", new Set(["src", "alt"])],
  ["table", new Set(["background"])],
  ["td", new Set(["background"])],
  ["th", new Set(["background"])],
]);
const URL_ATTRS = new Set(["href", "src", "background"]);

const SPACE = /[\t\n\f\r ]/;
const escapeText = (s) => String(s).replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s) => String(s).replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A literal http(s) / mailto / tel prefix: an entity-encoded or relative value never passes. */
function safeUrl(value, tag, name) {
  const compact = String(value).replace(/[\u0000- ]+/g, "");
  if (/^https?:\/\//i.test(compact)) return true;
  if (tag === "a" && name === "href") return /^(mailto:|tel:|#)/i.test(compact);
  if (tag === "img" && name === "src") return /^data:image\/(png|gif|jpe?g|webp);base64,[a-z0-9+/=]+$/i.test(compact);
  return false;
}

/** Reads the tag starting at src[i] ("<" or "</"). Returns { name, closing, attrs, next }, or null if it never ends. */
function readTag(src, i) {
  const n = src.length;
  let j = i + 1;
  const closing = src[j] === "/";
  if (closing) j++;
  const nameStart = j;
  while (j < n && !SPACE.test(src[j]) && src[j] !== "/" && src[j] !== ">") j++;
  const name = src.slice(nameStart, j).toLowerCase();
  const attrs = [];
  for (;;) {
    while (j < n && (SPACE.test(src[j]) || src[j] === "/")) j++;
    if (j >= n) return null;
    if (src[j] === ">") return { name, closing, attrs, next: j + 1 };
    const attrStart = j;
    if (src[j] === "=") j++;
    while (j < n && !SPACE.test(src[j]) && src[j] !== "/" && src[j] !== ">" && src[j] !== "=") j++;
    const attrName = src.slice(attrStart, j).toLowerCase();
    while (j < n && SPACE.test(src[j])) j++;
    let value = "";
    if (src[j] === "=") {
      j++;
      while (j < n && SPACE.test(src[j])) j++;
      if (j >= n) return null;
      const quote = src[j];
      if (quote === '"' || quote === "'") {
        const end = src.indexOf(quote, j + 1);
        if (end === -1) return null;
        value = src.slice(j + 1, end);
        j = end + 1;
      } else {
        const valueStart = j;
        while (j < n && !SPACE.test(src[j]) && src[j] !== ">") j++;
        value = src.slice(valueStart, j);
      }
    }
    attrs.push([attrName, value]);
  }
}

function sanitizeEmailHtml(input, { text = escapeText, attr = (_tag, _name, value) => value } = {}) {
  const src = String(input || "").replace(/\u0000/g, "");
  const n = src.length;
  const out = [];
  let skip = null; // { name, depth } while inside a dropped container
  let inLink = false; // inside an <a href> written out below
  let i = 0;
  const emitText = (s) => { if (s && !skip) out.push(text(s, { inLink })); };
  const closeLink = () => { if (inLink) out.push("</a>"); inLink = false; };

  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt === -1) { emitText(src.slice(i)); break; }
    emitText(src.slice(i, lt));
    i = lt;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src[i + 1] === "!" || src[i + 1] === "?") {
      const end = src.indexOf(">", i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (!/^<\/?[a-zA-Z]/.test(src.slice(i, i + 3))) { emitText("<"); i += 1; continue; }

    const tag = readTag(src, i);
    if (!tag) break; // a tag that never closes: nothing after it is markup we can vouch for
    i = tag.next;
    const { name, closing, attrs } = tag;

    if (skip) {
      if (name === skip.name) {
        skip.depth += closing ? -1 : 1;
        if (skip.depth === 0) skip = null;
      }
      continue;
    }
    if (RAW_TEXT_TAGS.has(name)) {
      if (closing) continue;
      if (name === "plaintext") break;
      const end = src.slice(i).search(new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "i"));
      if (end === -1) break;
      const endTag = readTag(src, i + end);
      if (!endTag) break;
      i = endTag.next;
      continue;
    }
    if (DROPPED_CONTAINERS.has(name)) {
      if (!closing) skip = { name, depth: 1 };
      continue;
    }
    const outName = RENAMED_TAGS.get(name) || name;
    if (!ALLOWED_TAGS.has(outName)) continue;
    if (closing) {
      if (outName === "a") inLink = false;
      if (!VOID_TAGS.has(outName)) out.push(`</${outName}>`);
      continue;
    }
    if (outName === "a") closeLink(); // links do not nest: a new <a> ends the one before it
    const seen = new Set();
    let rendered = "";
    for (const [attrName, raw] of attrs) {
      if (seen.has(attrName)) continue; // browsers keep the first of a repeated attribute
      seen.add(attrName);
      if (!GLOBAL_ATTRS.has(attrName) && !TAG_ATTRS.get(outName)?.has(attrName)) continue;
      const value = attr(outName, attrName, raw);
      if (value === null || value === undefined) continue;
      if (URL_ATTRS.has(attrName) && !safeUrl(value, outName, attrName)) continue;
      rendered += ` ${attrName}="${escapeAttr(value)}"`;
    }
    out.push(`<${outName}${rendered}>`);
    if (outName === "a") inLink = rendered.includes(" href=");
  }
  closeLink();
  return out.join("");
}

module.exports = { sanitizeEmailHtml, escapeText };
