/**
 * A small Markdown renderer for the help site (no dependencies, so the VPS builds it with plain Node).
 * Supported: # headings (with optional {#id}), paragraphs, - / 1. lists (nested by indentation), ``` code,
 * | tables |, > quotes and > [!NOTE] / [!TIP] / [!WARNING] callouts, --- rules, `code`, **bold**, *italic*,
 * [links](/path/), <kbd>keys</kbd>. Everything else is text (HTML is escaped).
 */

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-");
}

/** Inline Markdown -> HTML. */
export function inline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${escapeHtml(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/&lt;kbd&gt;(.+?)&lt;\/kbd&gt;/g, "<kbd>$1</kbd>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const ext = /^https?:\/\//.test(href);
    return `<a href="${href}"${ext ? ' rel="noopener"' : ""}>${label}</a>`;
  });
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  return s;
}

const LIST_RE = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
const CALLOUTS = { NOTE: "Note", TIP: "Tip", WARNING: "Important" };

/**
 * Render a Markdown document. Returns { html, headings: [{ level, id, text }] }.
 */
export function renderMarkdown(src) {
  const headings = [];
  const usedIds = new Set();
  const html = renderBlocks(String(src).replace(/\r\n?/g, "\n").split("\n"), headings, usedIds);
  return { html, headings };
}

function uniqueId(base, used) {
  let id = base || "section";
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  used.add(id);
  return id;
}

function isBlockStart(line) {
  return /^#{1,4}\s/.test(line) || /^```/.test(line) || /^>/.test(line) || /^\|/.test(line) || LIST_RE.test(line) || /^---\s*$/.test(line);
}

function renderBlocks(lines, headings, usedIds) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = line.match(/^```\s*([\w-]*)\s*$/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      const lang = fence[1] ? ` class="language-${fence[1]}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }

    const h = line.match(/^(#{1,4})\s+(.*?)\s*(?:\{#([\w-]+)\})?\s*$/);
    if (h) {
      const level = h[1].length;
      const content = inline(h[2]);
      const id = uniqueId(h[3] || slugify(content), usedIds);
      headings.push({ level, id, text: content.replace(/<[^>]+>/g, "") });
      const anchor = level >= 2 ? ` <a class="anchor" href="#${id}" aria-label="Link to this section">#</a>` : "";
      out.push(`<h${level} id="${id}">${content}${anchor}</h${level}>`);
      i++;
      continue;
    }

    if (/^---\s*$/.test(line)) { out.push("<hr>"); i++; continue; }

    if (/^>/.test(line)) {
      const body = [];
      while (i < lines.length && /^>/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ""));
      const kind = body[0] && body[0].match(/^\[!(NOTE|TIP|WARNING)\]\s*$/);
      if (kind) {
        body.shift();
        const k = kind[1].toLowerCase();
        out.push(`<aside class="callout callout--${k}" role="note"><p class="callout__title">${CALLOUTS[kind[1]]}</p>${renderBlocks(body, headings, usedIds)}</aside>`);
      } else {
        out.push(`<blockquote>${renderBlocks(body, headings, usedIds)}</blockquote>`);
      }
      continue;
    }

    if (/^\|/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th scope="col">${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") +
          "</tbody></table></div>",
      );
      continue;
    }

    if (LIST_RE.test(line)) {
      const block = [];
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          // A blank line ends the list unless the next line continues it (indented or another item).
          const next = lines[i + 1];
          if (next && (LIST_RE.test(next) || /^\s{2,}\S/.test(next))) { i++; continue; }
          break;
        }
        if (!LIST_RE.test(l) && !/^\s+\S/.test(l) && block.length && isBlockStart(l)) break;
        block.push(l);
        i++;
      }
      out.push(renderList(block, 0).html);
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

/** Render list lines starting at `start`; items deeper than the first item's indent nest. */
function renderList(lines, start) {
  const first = lines[start].match(LIST_RE);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(LIST_RE);
    const ind = m ? m[1].length : lines[i].match(/^\s*/)[0].length;
    if (m && ind === indent) {
      items.push({ text: [m[3]], children: "" });
      i++;
    } else if (m && ind > indent) {
      const sub = renderList(lines, i);
      items[items.length - 1].children += sub.html;
      i = sub.next;
    } else if (m && ind < indent) {
      break;
    } else {
      if (ind < indent) break;
      items[items.length - 1].text.push(lines[i].trim());
      i++;
    }
  }
  const tag = ordered ? "ol" : "ul";
  const html = `<${tag}>${items.map((it) => `<li>${inline(it.text.join(" "))}${it.children}</li>`).join("")}</${tag}>`;
  return { html, next: i };
}

/** Split "---\nkey: value\n---\nbody" into { data, body }. */
export function frontMatter(src) {
  const m = String(src).replace(/\r\n?/g, "\n").match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) data[kv[1]] = kv[2].replace(/^"(.*)"$/, "$1").trim();
  }
  return { data, body: m[2] };
}
